import { useEffect, useState } from "react";
import type { Api } from "./api";
import type { SigninOutcome } from "./contract";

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

/** Signed out: the local sign-in command, and Google when this instance has it set up (spec 04 section 1). */
export function SignedOut({ api, outcome }: { api: Api; outcome?: Outcome | undefined }) {
  const [google, setGoogle] = useState(false);
  useEffect(() => { Promise.resolve().then(() => api.authMethods()).then((m) => setGoogle(m.google)).catch(() => undefined); }, [api]);
  return (
    <main className="signed-out" data-testid="signed-out">
      <h1>Signed out</h1>
      {outcome ? <p className="error" role="alert" data-testid="signin-outcome">{OUTCOME_TEXT[outcome]}{outcome === "failed" || outcome === "cloud_unreachable" ? " On the computer running Orcie, ./orcie signin always works." : ""}</p> : <p>Your session has ended.</p>}
      {google ? <p><a className="google-signin" data-testid="google-signin" href="/api/auth/google/start">Sign in with Google</a></p> : null}
      <p>{google ? "Or, on the computer running Orcie, run" : "Run"} <code>./orcie signin</code> to get a sign-in link.</p>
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
