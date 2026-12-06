import { useEffect, useState } from "react";
import type { Api } from "./api";
import type { SigninOutcome } from "./contract";
import { Logo } from "./Icons";

// The fixed ?signin= codes (spec 04 section 1, D40). cloud_unreachable arrives with D40's contract; until then it is simply known here.
type Outcome = SigninOutcome | "cloud_unreachable";
const OUTCOME_TEXT: Readonly<Record<Outcome, string>> = {
  failed: "Signing in with Google didn't work.",
  cloud_unreachable: "Signing in with Google didn't work: the Automapal cloud may be unreachable, so try again in a few minutes.",
  rate_limited: "Too many sign-in attempts. Try again later.",
  disabled: "This account has been turned off by the owner of this Orcie.",
};

/** Read the fixed `?signin=` code a failed Google callback adds, then take it out of the address so a reload doesn't repeat it. */
export type { Outcome as SigninOutcomeCode };
export function takeSigninOutcome(): Outcome | undefined {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("signin");
  if (code === null) return undefined;
  params.delete("signin");
  const rest = params.toString();
  window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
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
export function SignedOut({ api, outcome }: { api: Api; outcome?: Outcome | undefined }) {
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

/** A signed-in person the owner hasn't approved yet: nothing to see until they do. */
export function WaitingScreen({ onSignOut, onRecheck, recheckMs = 15_000 }: { onSignOut: () => void; onRecheck?: () => void; recheckMs?: number }) {
  // Look again now and then, so approval shows without a reload.
  useEffect(() => {
    if (!onRecheck || recheckMs <= 0) return;
    const t = setInterval(onRecheck, recheckMs);
    return () => clearInterval(t);
  }, [onRecheck, recheckMs]);
  return (
    <main className="signed-out" data-testid="waiting-approval">
      <h1>Waiting for approval</h1>
      <p>You're signed in. The owner of this Orcie needs to approve you before you can see any conversations.</p>
      <p>Check back later, or ask the owner to approve you.</p>
      <button type="button" className="link" data-testid="waiting-signout" onClick={onSignOut}>Sign out</button>
    </main>
  );
}
