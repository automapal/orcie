import { useEffect, useState } from "react";
import type { Api } from "./api";
import type { SigninOutcome } from "./contract";

const OUTCOME_TEXT: Readonly<Record<SigninOutcome, string>> = {
  failed: "Signing in with Google didn't work. Please try again.",
  rate_limited: "Too many sign-in attempts. Try again later.",
  disabled: "This account has been turned off by the owner of this Orcie.",
};

/** Read the fixed `?signin=` code a failed Google callback adds, then take it out of the address so a reload doesn't repeat it. */
export function takeSigninOutcome(): SigninOutcome | undefined {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("signin");
  if (code === null) return undefined;
  params.delete("signin");
  const rest = params.toString();
  window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
  return Object.prototype.hasOwnProperty.call(OUTCOME_TEXT, code) ? (code as SigninOutcome) : "failed";
}

/** Signed out: the local sign-in command, and Google when this instance has it set up (spec 04 section 1). */
export function SignedOut({ api, outcome }: { api: Api; outcome?: SigninOutcome | undefined }) {
  const [google, setGoogle] = useState(false);
  useEffect(() => { Promise.resolve().then(() => api.authMethods()).then((m) => setGoogle(m.google)).catch(() => undefined); }, [api]);
  return (
    <main className="signed-out" data-testid="signed-out">
      <h1>Signed out</h1>
      {outcome ? <p className="error" role="alert" data-testid="signin-outcome">{OUTCOME_TEXT[outcome]}</p> : <p>Your session has ended.</p>}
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
