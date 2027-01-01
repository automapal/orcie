import { useEffect, useId, useRef, useState } from "react";
import { copyText } from "./copyText";
import { isJoinToken, signinStartHref, type Api, type JoinInfo } from "./api";
import type { MemberSessionState, SigninOutcome, SigninOutcomeView, SigninSourceView } from "./contract";
import { Logo } from "./Icons";
import { PasswordJoinForm, PasswordSignIn } from "./Password";
import { t, type TKey, useLocale, useT } from "./i18n";
import { LanguagePicker } from "./i18n/LanguagePicker";
import { rich } from "./i18n/rich";
import { serverForm } from "./commands";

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

/**
 * d1632 §4 [automapal-orcie-be-3]: a sign-in plugin's refusal lands on `/?signin=failed&outcome=<id>`. Read the one-use id and take
 * it out of the address (the server forgets it once read, so a reload only shows the generic text).
 */
export function takePluginOutcomeId(): string | undefined {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("outcome");
  if (id === null) return undefined;
  params.delete("outcome");
  const rest = params.toString();
  window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : undefined;
}

/** The plugin's own words, in the page's language, else English: always a text node, never markup. */
function PluginOutcome({ view, id }: { view: SigninOutcomeView; id: string }) {
  const tr = useT();
  const locale = useLocale();
  const text = (locale === "zh-CN" ? view.message?.["zh-CN"] : undefined) ?? view.message?.en;
  return (
    <div className="error" role="alert" data-testid="signin-outcome" id={id}>
      <p data-testid="signin-plugin-said">{tr("signin.outcome.pluginSaid", { label: view.source })}</p>
      <p data-testid="signin-plugin-message">{text ?? tr("signin.outcome.pluginRefused")}</p>
    </div>
  );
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
const LAN_LINK_COMMAND_MAC = "orcie lan link";
const LAN_LINK_COMMAND = serverForm(LAN_LINK_COMMAND_MAC);
const SIGNIN_COMMAND_SERVER = serverForm(SIGNIN_COMMAND);
type CopyWhich = "brew" | "folder" | "server" | "lan" | "lanMac";
const COPY_TEXT: Readonly<Record<CopyWhich, string>> = { brew: SIGNIN_COMMAND, folder: SIGNIN_COMMAND_FOLDER, server: SIGNIN_COMMAND_SERVER, lan: LAN_LINK_COMMAND, lanMac: LAN_LINK_COMMAND_MAC };

/** Signed out: what Orcie is (first visit) or what happened, then how to get in, step by step (spec 04 section 1). */
export function SignedOut({ api, outcome, pluginOutcome, onSignedIn }: { api: Api; outcome?: Outcome | undefined; pluginOutcome?: string | undefined; onSignedIn?: () => void }) {
  const [google, setGoogle] = useState(false);
  const [lan, setLan] = useState(false);
  const [automapal, setAutomapal] = useState(false);
  // #1632 slice 2: the server's list of enabled sign-in sources, in its order; undefined from an older server (the booleans).
  const [sources, setSources] = useState<readonly SigninSourceView[] | undefined>(undefined);
  const [copied, setCopied] = useState<"" | CopyWhich>("");
  const [copyFailed, setCopyFailed] = useState(false);
  const kind = signedOutKind();
  const tr = useT();
  const outcomeId = useId();
  // d1632 §4: a plugin's refusal, fetched once by its outcome id; the generic "failed" text until (or unless) it arrives.
  const [refusal, setRefusal] = useState<SigninOutcomeView | undefined>(undefined);
  const refusalId = outcome === "failed" ? pluginOutcome : undefined;
  useEffect(() => {
    if (!refusalId) return;
    let live = true;
    Promise.resolve().then(() => api.signinOutcome(refusalId)).then((v) => { if (live) setRefusal(v); }).catch(() => undefined);
    return () => { live = false; };
  }, [api, refusalId]);
  useEffect(() => { Promise.resolve().then(() => api.authMethods()).then((m) => { setGoogle(m.google); setLan(m.lan === true); setAutomapal(m.automapal === true); setSources(m.sources); }).catch(() => undefined); }, [api]);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  // [automapal-orcie-fe-3] Empty the status first and fill it on the next tick, so a second copy (or a second failure)
  // changes its text and is read out again; one timer, so an earlier copy's reset can't blank a later one.
  const copy = (which: CopyWhich) => {
    clearTimeout(copyTimer.current);
    setCopied(""); setCopyFailed(false);
    const show = (ok: boolean) => { copyTimer.current = setTimeout(() => {
      if (ok) { setCopied(which); copyTimer.current = setTimeout(() => setCopied(""), 2000); } else setCopyFailed(true);
    }, 0); };
    void copyText(COPY_TEXT[which]).then(() => show(true), () => show(false));
  };
  const cmd = (which: CopyWhich, testId: string) => <CopyCmd text={COPY_TEXT[which]} testId={testId} copied={copied === which} onCopy={() => copy(which)} />;
  // [automapal-orcie-fe-3] A button's new text ("Copied") isn't read out: this line says what was copied, or that it failed.
  const copyStatus = <p className="sr-only" role="status" data-testid="signin-copy-status">{copied ? tr("signin.copiedStatus", { cmd: COPY_TEXT[copied] }) : copyFailed ? tr("signin.copyFailed") : ""}</p>;
  // Owner, 2026-12-17: on the home-network address only a link from the server signs you in, so say that and nothing else.
  // #184: unless the server offers Google there (its https listener, through the cloud): then the usual page without the terminal card.
  // On plain http this link is the only way back in once the 2 h session ends, so it stays (server-commands test, LAN_LINK_KEPT).
  if (lan && !google) return (
    <main className="signed-out" data-testid="signed-out">
      <div className="so-top"><p className="so-brand"><Logo />Orcie</p><LanguagePicker /></div>
      <div className="so-card" data-testid="signin-lan-card">
        <h1>{tr("signin.lan.title")}</h1>
        <p className="so-lead">{tr("signin.lan.lead")}</p>
        <p className="so-cmd-label">{tr("signin.lan.cmd")}</p>
        {cmd("lan", "signin-lan-copy")}
        <p className="so-cmd-label">{tr("signin.lan.cmdMac")}</p>
        {cmd("lanMac", "signin-lan-copy-mac")}
      </div>
      {copyStatus}
    </main>
  );
  return (
    <main className="signed-out" data-testid="signed-out">
      <div className="so-top"><p className="so-brand"><Logo />Orcie</p><LanguagePicker /></div>
      <h1>{tr(kind === "first" ? "signin.title.first" : kind === "by-hand" ? "signin.title.byHand" : "signin.title.ended")}</h1>
      {/* #450 [automapal-orcie-fe-4]: the failed sign-in is the description of the button that tries it again. */}
      {/* #1660 [automapal-orcie-fe-3]: after a session ends the lead opens with d1660 §6's line, session.ended. */}
      {refusal && refusalId ? <PluginOutcome view={refusal} id={outcomeId} />
        : outcome ? <p className="error" role="alert" data-testid="signin-outcome" id={outcomeId}>{tr(OUTCOME_KEY[outcome])}</p>
        : <p className="so-lead">{kind === "ended" ? <>{tr("session.ended")} </> : null}{tr(kind === "first" ? "signin.lead.first" : kind === "by-hand" ? "signin.lead.byHand" : "signin.lead.ended")}</p>}
      {/* D149 PR 2: on the https home-network address through the cloud, one Automapal button (the cloud's page has Google and
          email), and the password form only for members, behind a toggle. */}
      {sources ? <div className="signin-sources" data-testid="signin-sources">{sources.map((s) => <SourceButton key={s.id} source={s} automapal={automapal} describedBy={outcome ? outcomeId : undefined} api={api} onSignedIn={onSignedIn} />)}</div> : <>
      {automapal ? <p><a className="google-signin" data-testid="automapal-signin" aria-describedby={outcome ? outcomeId : undefined} href="/api/auth/google/start">{tr("signin.automapal")}</a></p>
        : google ? <p><a className="google-signin" data-testid="google-signin" aria-describedby={outcome ? outcomeId : undefined} href="/api/auth/google/start">{tr("signin.google")}</a></p> : null}
      {onSignedIn ? <PasswordSignIn api={api} onSignedIn={onSignedIn} member={automapal} /> : null}
      </>}
      {/* #184 + the server-commands rule: over the https home address the owner signs in with the cloud account above, as setup
          linked it, so neither `lan link` nor `orcie signin` (whose link opens on that computer only) is offered here. */}
      {lan ? null : <div className="so-card">
        <h2>{tr(google ? "signin.card.owner" : "signin.card")}</h2>
        <ol className="so-steps">
          <li>{tr("signin.step.terminal")}</li>
          <li>{tr("signin.step.run")} {cmd("brew", "signin-copy")}
            <span className="so-alt" data-testid="signin-alt">{tr("signin.step.alt")} {cmd("folder", "signin-copy-folder")}</span>
            <span className="so-alt" data-testid="signin-alt-server">{tr("signin.step.server")} {cmd("server", "signin-copy-server")}</span></li>
          <li>{tr("signin.step.open")}</li>
        </ol>
      </div>}
      {copyStatus}
    </main>
  );
}

/**
 * #1632 slice 2 [automapal-orcie-frontend]: one enabled sign-in source on the login page (design d1632 §1). Google and the
 * password form look as they always have. A plugin's label is plain text on one neutral button, never its own icon, colour or
 * HTML. A source the server says is `unavailable` (its plugin stopped or failing) shows, disabled, with why.
 */
function SourceButton({ source, automapal, describedBy, api, onSignedIn }: { source: SigninSourceView; automapal: boolean; describedBy: string | undefined; api: Api; onSignedIn: (() => void) | undefined }) {
  const tr = useT();
  const whyId = useId();
  if (source.kind === "password") return onSignedIn ? <PasswordSignIn api={api} onSignedIn={onSignedIn} member={automapal} /> : null;
  const google = source.kind === "google";
  const text = google ? tr(automapal ? "signin.automapal" : "signin.google") : source.label;
  const testId = google ? (automapal ? "automapal-signin" : "google-signin") : `signin-source-${source.id}`;
  const className = google ? "google-signin" : "google-signin signin-source";
  const href = google ? "/api/auth/google/start" : signinStartHref(source.id);
  if (source.state === "unavailable" || href === undefined) return (
    <p className="signin-source-off">
      <button type="button" className={className} data-testid={testId} data-state="unavailable" disabled aria-describedby={whyId}>{text}</button>
      {" "}<span className="admin-sub" id={whyId} data-testid={`${testId}-unavailable`}>{tr("signin.source.unavailable")}</span>
    </p>
  );
  return <p><a className={className} data-testid={testId} data-state="ok" aria-describedby={describedBy} href={href}>{text}</a></p>;
}

/** [automapal-orcie-fe-3] A command and its Copy button. Every button reads "Copy", so each is described by its own command
 *  (a screen reader's list of buttons tells them apart); the words stay the visible ones, in every language. */
function CopyCmd({ text, testId, copied, onCopy }: { text: string; testId: string; copied: boolean; onCopy: () => void }) {
  const tr = useT();
  const id = useId();
  return <span className="so-cmd"><code id={id}>{text}</code><button type="button" className="so-copy" data-testid={testId} aria-describedby={id} onClick={onCopy}>{tr(copied ? "common.copied" : "common.copy")}</button></span>;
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
  const tr = useT();
  const once = useOneAction();
  return (
    <main className="signed-out" data-testid="waiting-approval" data-status={denied ? "denied" : "pending"}>
      {/* #186 [automapal-orcie-frontend]: the same top as the sign-in page, so a member can pick their language while they wait. */}
      <div className="so-top"><p className="so-brand"><Logo />Orcie</p><LanguagePicker /></div>
      <h1>{tr(denied ? "signin.waiting.title.denied" : "signin.waiting.title.pending")}</h1>
      {/* A polite status region: the recheck turning pending into denied is read out without moving focus. */}
      <div role="status" data-testid="waiting-status">
        {denied
          ? <p data-testid="waiting-denied">{deniedText(host, state?.retryAfter)}</p>
          : <p data-testid="waiting-lead">{tr("signin.waiting.lead", { host })}</p>}
      </div>
      <button type="button" className="link" data-testid="waiting-signout" {...once.button("signOut", onSignOut)}>{tr(once.busy === "signOut" ? "signin.signingOut" : "signin.signOut")}</button>
      {once.status}
    </main>
  );
}

/**
 * Commander (resume plan, item 3): the session is valid but this Orcie refuses it (403 other than the two-step prompt: a member
 * denied or not yet let in, or an account with no place here). Say so, with Sign out, instead of "Loading…" for ever.
 */
export function NoAccessScreen({ onSignOut, code, host = window.location.host }: { onSignOut: () => void; code?: string | undefined; host?: string }) {
  const tr = useT();
  const once = useOneAction();
  return (
    <main className="signed-out" data-testid="no-access" data-code={code ?? ""}>
      <h1>{tr("signin.noAccess.title")}</h1>
      <p data-testid="no-access-lead">{tr(code === "denied" ? "signin.noAccess.denied" : code === "pending" ? "signin.noAccess.pending" : "signin.noAccess.other", { host })}</p>
      <button type="button" className="primary" data-testid="no-access-signout" {...once.button("signOut", onSignOut)}>{tr(once.busy === "signOut" ? "signin.signingOut" : "signin.signOut")}</button>
      {once.status}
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
const SIGNIN_CMD = "orcie signin";
const SUDO_SIGNIN_CMD = "sudo orcie signin";
const SSH_CMD = "ssh -L PORT:127.0.0.1:PORT you@server";
export function SetupTwoStepFirstScreen({ onRetry, onSignOut, lan = false }: { onRetry: () => void; onSignOut: () => void; lan?: boolean }) {
  const tr = useT();
  const once = useOneAction();
  return (
    <main className="signed-out" data-testid="setup-two-step-first">
      <h1>{SETUP_TWO_STEP_TEXT.heading}</h1>
      <p data-testid="setup-two-step-lead">{SETUP_TWO_STEP_TEXT.lead}</p>
      {lan ? <p data-testid="setup-two-step-lan">{SETUP_TWO_STEP_TEXT.lan}</p> : null}
      <p data-testid="setup-two-step-how">{rich(tr("twostep.first.how"), { signin: <code>{SIGNIN_CMD}</code>, sudoSignin: <code>{SUDO_SIGNIN_CMD}</code> })}</p>
      <p className="admin-sub">{rich(tr("twostep.first.ssh"), { ssh: <code>{SSH_CMD}</code> })}</p>
      <p>{SETUP_TWO_STEP_TEXT.after}</p>
      <div className="row">
        <button type="button" className="primary" data-testid="setup-two-step-retry" {...once.button("retry", onRetry)}>{tr(once.busy === "retry" ? "signin.retrying" : "twostep.first.retry")}</button>
        <button type="button" className="link" data-testid="setup-two-step-signout" {...once.button("signOut", onSignOut)}>{tr(once.busy === "signOut" ? "signin.signingOut" : "twostep.first.signOut")}</button>
      </div>
      {once.status}
    </main>
  );
}

/** The first load failed for another reason (server error, network): say so and offer to try again, instead of "Loading…" for ever. */
export function LoadFailedScreen({ onRetry, onSignOut }: { onRetry: () => void; onSignOut: () => void }) {
  const tr = useT();
  const once = useOneAction();
  return (
    <main className="signed-out" data-testid="load-failed">
      <h1>{tr("signin.loadFailed.title")}</h1>
      <p>{tr("signin.loadFailed.lead")}</p>
      <div className="row">
        <button type="button" className="primary" data-testid="load-retry" {...once.button("retry", onRetry)}>{tr(once.busy === "retry" ? "signin.retrying" : "signin.loadFailed.retry")}</button>
        <button type="button" className="link" data-testid="load-failed-signout" {...once.button("signOut", onSignOut)}>{tr(once.busy === "signOut" ? "signin.signingOut" : "signin.signOut")}</button>
      </div>
      {once.status}
    </main>
  );
}

/** #450 [automapal-orcie-fe-4]: Sign out and Try again on these screens leave the page (a reload or the sign-in page), so the
 *  first press is the only one: after it every button here is aria-disabled (focus stays where it was) and does nothing, the
 *  pressed one says what is happening, and a status line says it too. The screen is new each time it is shown again. */
function useOneAction() {
  const pressed = useRef<"signOut" | "retry" | undefined>(undefined);
  const [busy, setBusy] = useState<"signOut" | "retry" | undefined>(undefined);
  const tr = useT();
  const button = (which: "signOut" | "retry", act: () => void) => ({
    "aria-disabled": busy !== undefined,
    onClick: () => { if (pressed.current) return; pressed.current = which; setBusy(which); act(); },
  });
  const status = <p className="sr-only" role="status" data-testid="signin-action-status">{busy ? tr(busy === "signOut" ? "signin.signingOut" : "signin.retrying") : ""}</p>;
  return { busy, button, status };
}

/** The refusal, with when they can ask again if the server said (#189: one whole sentence per wait, so each language orders it). */
export function deniedText(host: string, retryAfter?: number): string {
  if (retryAfter === undefined) return t("signin.waiting.denied", { host });
  if (retryAfter <= 90) return t("signin.waiting.deniedAgain.minute", { host });
  const hours = Math.round(retryAfter / 3600);
  if (hours < 36) return t("signin.waiting.deniedAgain.hours", { host, count: Math.max(1, hours) });
  return t("signin.waiting.deniedAgain.days", { host, count: Math.round(retryAfter / 86_400) });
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
  const tr = useT();
  const outcomeId = useId();
  return (
    <main className="signed-out join-page" data-testid="join-page">
      <p className="so-brand"><Logo />Orcie</p>
      {info === undefined ? <h1>{tr("join.unknown.title")}</h1> : null}
      {/* #413 [automapal-orcie-fe-4]: one status region that stays in the page from the first render, so a screen reader hears
          the link turn out not to work (the loading line used to be swapped for the answer without a word). */}
      <div role="status" data-testid="join-status">
        {info === null ? <p className="so-lead" data-testid="join-loading">{tr("join.loading")}</p>
          : info === undefined ? <p className="so-lead" data-testid="join-unknown">{tr("join.unknown.lead")}</p> : null}
      </div>
      {info ? <>
          <h1 data-testid="join-title">{name ? rich(tr("join.title.named"), { name: <span className="join-name">{name}</span> }) : tr("join.title")}</h1>
          {outcome ? <p className="error" role="alert" data-testid="signin-outcome" id={outcomeId}>{tr(OUTCOME_KEY[outcome])}</p> : null}
          <p className="so-lead">{tr("join.lead")}</p>
          <p><a className="google-signin" data-testid="join-google" aria-describedby={outcome ? outcomeId : undefined} rel="noreferrer" href={`/api/auth/google/start?join=${encodeURIComponent(token)}`}>{tr("signin.google")}</a></p>
          <p className="admin-sub" data-testid="join-note">{tr("join.note")}</p>
          {onSignedIn ? <PasswordJoinForm api={api} token={token} kind={info.kind} onSignedIn={onSignedIn} /> : null}
        </> : null}
    </main>
  );
}
