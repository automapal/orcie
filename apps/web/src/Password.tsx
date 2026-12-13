// D109: email and password for members who joined by invite (row 0e040372). Nothing here is kept in browser storage; the
// password lives only in the input until it is sent, and the fields are cleared after every answer that isn't a form error.
import { useEffect, useState, type FormEvent } from "react";
import { ApiError, isResetToken, PASSWORD_MAX, PASSWORD_MIN, type Api } from "./api";

export const PASSWORD_TEXT: Readonly<Record<string, string>> = {
  bad_email: "That doesn't look like an email address.",
  bad_request: "Fill in both fields.",
  email_taken: "Someone here already uses that email. Sign in instead, or use another address.",
  email_mismatch: "This invite was sent to a different email address. Use that address.",
  password_too_short: `Use at least ${PASSWORD_MIN} characters.`,
  password_too_long: `Use at most ${PASSWORD_MAX} characters.`,
  password_too_common: "That password is too easy to guess. Choose another.",
  link_unknown: "That link doesn't work any more: it was used, expired or revoked. Ask whoever sent it for a new one.",
  rate_limited: "Too many tries. Wait 15 minutes and try again.",
  requests_full: "Too many requests to use this Orcie are waiting. Try again later.",
  bad_credentials: "That email and password don't match.",
  bad_current: "Your current password isn't right.",
  disabled: "This account has been turned off by the owner of this Orcie.",
  second_factor_unavailable: "Signing in with a password works only on the owner's computer for now. Elsewhere it needs a second check that isn't ready yet.",
  no_password: "This person signs in with Google, so there's no password to reset.",
};
const FALLBACK = "That didn't work. Try again.";

export function passwordErrorText(e: unknown, context: "join" | "signin" | "reset" | "change" = "join"): string {
  if (!(e instanceof ApiError)) return FALLBACK;
  if (e.code === "bad_credentials" && context === "change") return PASSWORD_TEXT["bad_current"]!;
  return (e.code && PASSWORD_TEXT[e.code]) ?? (e.status === 429 ? PASSWORD_TEXT["rate_limited"]! : FALLBACK);
}

/** The same length rule as the server, counted in characters as typed. */
export function passwordLocalProblem(p: string): string | undefined {
  const n = [...p].length;
  if (n < PASSWORD_MIN) return PASSWORD_TEXT["password_too_short"];
  if (n > PASSWORD_MAX) return PASSWORD_TEXT["password_too_long"];
  return undefined;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** D109: on /join, set an email and password instead of using Google. */
export function PasswordJoinForm({ api, token, kind, onSignedIn }: { api: Pick<Api, "joinWithPassword">; token: string; kind?: "link" | "email" | undefined; onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState(false);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const e = email.trim();
    if (!EMAIL_SHAPE.test(e)) { setError(PASSWORD_TEXT["bad_email"]!); return; }
    const local = passwordLocalProblem(password);
    if (local) { setError(local); return; }
    setBusy(true); setError("");
    api.joinWithPassword(token, e, password).then((r) => {
      setPassword("");
      // Signed in (on the Mac, or queued with a pending session): Root reads the session and shows the app or the waiting page.
      if (r.signedIn) onSignedIn(); else setMade(true);
    }, (err: unknown) => {
      // A refused password or email keeps the email so it can be fixed; anything else starts again.
      if (!(err instanceof ApiError && (err.code === "bad_email" || err.code?.startsWith("password_") || err.code === "email_taken" || err.code === "email_mismatch"))) setPassword("");
      setError(passwordErrorText(err, "join"));
    }).finally(() => setBusy(false));
  };
  if (made) return (
    <div className="so-card" data-testid="join-password-made" role="status">
      <h2>Your account is ready</h2>
      <p>{PASSWORD_TEXT["second_factor_unavailable"]} Sign in on the owner's computer with your email and password, or ask the owner.</p>
    </div>
  );
  return (
    <form className="so-card password-form" data-testid="join-password-form" onSubmit={submit} noValidate>
      <h2>Or use an email and password</h2>
      <label>Email
        <input type="email" data-testid="join-password-email" autoComplete="username" inputMode="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {kind === "email" ? <p className="admin-sub" data-testid="join-password-email-note">Use the address this invite was sent to.</p>
        : <p className="admin-sub" data-testid="join-password-email-note">This is your sign-in name here. Orcie doesn't send it any mail.</p>}
      <label>Password
        <input type="password" data-testid="join-password-password" autoComplete="new-password" maxLength={PASSWORD_MAX * 2} value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <p className="admin-sub">At least {PASSWORD_MIN} characters. A few words you'll remember work well.</p>
      {error ? <p className="error" role="alert" data-testid="join-password-error">{error}</p> : null}
      <button type="submit" className="primary" data-testid="join-password-submit" disabled={busy}>{busy ? "Joining…" : "Join"}</button>
    </form>
  );
}

/** D109: on the signed-out screen, members who joined with a password sign in here. Folded away so the owner's screen stays as it was. */
export function PasswordSignIn({ api, onSignedIn }: { api: Pick<Api, "signInWithPassword">; onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    if (!email.trim() || !password) { setError(PASSWORD_TEXT["bad_request"]!); return; }
    setBusy(true); setError("");
    api.signInWithPassword(email.trim(), password).then(() => { setPassword(""); onSignedIn(); },
      (err: unknown) => { setPassword(""); setError(passwordErrorText(err, "signin")); }).finally(() => setBusy(false));
  };
  return (
    <details className="so-card password-signin" data-testid="password-signin">
      <summary>Joined with an email and password?</summary>
      <form className="password-form" onSubmit={submit} noValidate>
        <label>Email
          <input type="email" data-testid="password-signin-email" autoComplete="username" inputMode="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>Password
          <input type="password" data-testid="password-signin-password" autoComplete="current-password" maxLength={1024} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error ? <p className="error" role="alert" data-testid="password-signin-error">{error}</p> : null}
        <button type="submit" className="primary" data-testid="password-signin-submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <p className="admin-sub">Forgot it? Ask the owner of this Orcie for a reset link.</p>
      </form>
    </details>
  );
}

/** D109: the token in a `/reset/<token>` address, or undefined. */
export function resetTokenOf(pathname: string = window.location.pathname): string | undefined {
  const m = /^\/reset\/([^/]+)\/?$/.exec(pathname);
  return m && isResetToken(m[1]!) ? m[1] : undefined;
}

/** D109: a one-time reset link the owner sent. Setting a new password ends every sign-in of that member; then they sign in again. */
export function ResetPage({ api, token }: { api: Pick<Api, "resetUsable" | "resetPassword">; token: string }) {
  const [usable, setUsable] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.resetUsable(token)).then((v) => { if (live) setUsable(v); }, () => { if (live) setUsable(false); });
    return () => { live = false; };
  }, [api, token]);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const local = passwordLocalProblem(password);
    if (local) { setError(local); return; }
    setBusy(true); setError("");
    api.resetPassword(token, password).then(() => { setPassword(""); setDone(true); window.history.replaceState({}, "", "/"); }, (err: unknown) => {
      if (err instanceof ApiError && err.code === "link_unknown") setUsable(false);
      setError(passwordErrorText(err, "reset"));
    }).finally(() => setBusy(false));
  };
  return (
    <main className="signed-out reset-page" data-testid="reset-page">
      {usable === null ? <p className="so-lead" data-testid="reset-loading">Checking your link…</p>
        : done ? <>
          <h1>Password changed</h1>
          <p className="so-lead" data-testid="reset-done">Sign in with your email and the new password. Any other sign-ins you had have ended.</p>
          <p><a className="primary-link" data-testid="reset-signin" href="/">Go to sign in</a></p>
        </> : !usable ? <>
          <h1>This reset link doesn't work</h1>
          <p className="so-lead" data-testid="reset-unknown">It may have been used or expired. Ask the owner of this Orcie for a new one.</p>
        </> : <>
          <h1>Choose a new password</h1>
          <form className="so-card password-form" data-testid="reset-form" onSubmit={submit} noValidate>
            <label>New password
              <input type="password" data-testid="reset-password" autoComplete="new-password" maxLength={PASSWORD_MAX * 2} value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <p className="admin-sub">At least {PASSWORD_MIN} characters. This link works once.</p>
            {error ? <p className="error" role="alert" data-testid="reset-error">{error}</p> : null}
            <button type="submit" className="primary" data-testid="reset-submit" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
          </form>
        </>}
    </main>
  );
}

/** D109: a password member changes their own password. Their other sign-ins end (the server does that). */
export function ChangePassword({ api }: { api: Pick<Api, "changePassword"> }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const local = passwordLocalProblem(next);
    if (!current) { setError(PASSWORD_TEXT["bad_current"]!); return; }
    if (local) { setError(local); return; }
    setBusy(true); setError(""); setDone(false);
    api.changePassword(current, next).then(() => { setCurrent(""); setNext(""); setDone(true); },
      (err: unknown) => { setCurrent(""); setError(passwordErrorText(err, "change")); }).finally(() => setBusy(false));
  };
  return (
    <form className="password-form" data-testid="change-password" onSubmit={submit} noValidate>
      <label>Current password
        <input type="password" data-testid="change-password-current" autoComplete="current-password" maxLength={1024} value={current} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      <label>New password
        <input type="password" data-testid="change-password-next" autoComplete="new-password" maxLength={PASSWORD_MAX * 2} value={next} onChange={(e) => setNext(e.target.value)} />
      </label>
      {error ? <p className="error" role="alert" data-testid="change-password-error">{error}</p> : null}
      {done ? <p role="status" data-testid="change-password-done">Password changed. Your other sign-ins have ended.</p> : null}
      <button type="submit" className="primary" data-testid="change-password-submit" disabled={busy}>{busy ? "Saving…" : "Change password"}</button>
    </form>
  );
}
