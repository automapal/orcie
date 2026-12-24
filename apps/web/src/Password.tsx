// D109: email and password for members who joined by invite (row 0e040372). Nothing here is kept in browser storage; the
// password lives only in the input until it is sent, and the fields are cleared after every answer that isn't a form error.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Logo } from "./Icons";
import { ApiError, isResetToken, PASSWORD_MAX, PASSWORD_MIN, type Api } from "./api";
import { t, type TVars, useT } from "./i18n";

// D140: the words are in the catalogs (i18n/*.json); each entry is read in the current language when it is used.
const PASSWORD_CODES = ["bad_email", "bad_request", "email_taken", "email_mismatch", "password_too_short", "password_too_long", "password_too_common", "link_unknown", "rate_limited", "requests_full", "bad_credentials", "bad_current", "disabled", "no_own_password", "no_password", "signs_in_with_google", "signs_in_with_automapal"] as const;
const PASSWORD_VARS: Readonly<Record<string, TVars>> = { password_too_short: { min: PASSWORD_MIN }, password_too_long: { max: PASSWORD_MAX } };
export const PASSWORD_TEXT: Readonly<Record<string, string>> = Object.defineProperties({} as Record<string, string>,
  Object.fromEntries(PASSWORD_CODES.map((c) => [c, { enumerable: true, get: () => t(`password.error.${c}`, PASSWORD_VARS[c]) }])));
const fallback = () => t("password.error.generic");

export function passwordErrorText(e: unknown, context: "join" | "signin" | "reset" | "change" = "join"): string {
  if (!(e instanceof ApiError)) return fallback();
  if (e.code === "bad_credentials" && context === "change") return PASSWORD_TEXT["bad_current"]!;
  if (context === "change" && e.status === 404) return PASSWORD_TEXT["no_own_password"]!;
  return (e.code && PASSWORD_TEXT[e.code]) ?? (e.status === 429 ? PASSWORD_TEXT["rate_limited"]! : fallback());
}

/** The same length rule as the server, counted in characters as typed. */
export function passwordLocalProblem(p: string): string | undefined {
  const n = [...p].length;
  if (n < PASSWORD_MIN) return PASSWORD_TEXT["password_too_short"];
  if (n > PASSWORD_MAX) return PASSWORD_TEXT["password_too_long"];
  return undefined;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** #186 [automapal-orcie-frontend]: which field an error is about, so that field is marked invalid and takes focus. */
type Field = "email" | "password" | "both";
const EMAIL_CODES = new Set(["bad_email", "email_taken", "email_mismatch"]);
function fieldOf(err: unknown): Field {
  if (!(err instanceof ApiError) || !err.code) return "both";
  if (EMAIL_CODES.has(err.code)) return "email";
  return err.code.startsWith("password_") ? "password" : "both";
}
/** aria-invalid and aria-describedby for one field while an error shows. */
/** After an answer from the server: focus the field to fix, unless the person has moved on outside the form meanwhile
 *  (Submit was disabled while it waited, so focus may sit on it, or on the page where the browser dropped it). */
function focusField(el: HTMLInputElement | null): void {
  const now = document.activeElement;
  if (el && (!now || now === document.body || el.form?.contains(now))) el.focus();
}
const invalidProps = (error: string, field: Field, which: "email" | "password", id: string) =>
  error && (field === "both" || field === which) ? { "aria-invalid": true as const, "aria-describedby": id } : {};

/** D109: on /join, set an email and password instead of using Google. */
export function PasswordJoinForm({ api, token, kind, onSignedIn }: { api: Pick<Api, "joinWithPassword">; token: string; kind?: "link" | "email" | undefined; onSignedIn: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [field, setField] = useState<Field>("both");
  const errId = useId();
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const tr = useT();
  // A form error puts focus on the field to fix; a server answer does too as well.
  const fail = (text: string, f: Field, now: boolean) => {
    setError(text); setField(f);
    const el = (f === "email" ? emailRef : passwordRef).current;
    if (now) el?.focus(); else focusField(el);
  };
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    const e = email.trim();
    if (!EMAIL_SHAPE.test(e)) { fail(PASSWORD_TEXT["bad_email"]!, "email", true); return; }
    const local = passwordLocalProblem(password);
    if (local) { fail(local, "password", true); return; }
    setBusy(true); setError("");
    api.joinWithPassword(token, e, password).then((r) => {
      setPassword("");
      // D109 option B: always signed in (a queued joiner with a pending session). Root reads the session and shows the app or the waiting page.
      void r; onSignedIn();
    }, (err: unknown) => {
      // A refused password or email keeps the email so it can be fixed; anything else starts again.
      if (!(err instanceof ApiError && (err.code === "bad_email" || err.code?.startsWith("password_") || err.code === "email_taken" || err.code === "email_mismatch"))) setPassword("");
      fail(passwordErrorText(err, "join"), fieldOf(err), false);
    }).finally(() => setBusy(false));
  };
  return (
    <form className="so-card password-form" data-testid="join-password-form" onSubmit={submit} noValidate>
      <h2>{tr("password.join.heading")}</h2>
      <label>{tr("password.field.email")}
        <input ref={emailRef} type="email" data-testid="join-password-email" {...invalidProps(error, field, "email", errId)} autoComplete="username" inputMode="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      {kind === "email" ? <p className="admin-sub" data-testid="join-password-email-note">{tr("password.join.noteEmail")}</p>
        : <p className="admin-sub" data-testid="join-password-email-note">{tr("password.join.noteLink")}</p>}
      <label>{tr("password.field.password")}
        <input ref={passwordRef} type="password" data-testid="join-password-password" {...invalidProps(error, field, "password", errId)} autoComplete="new-password" maxLength={PASSWORD_MAX * 2} value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <p className="admin-sub">{tr("password.join.hint", { min: PASSWORD_MIN })}</p>
      {error ? <p className="error" role="alert" id={errId} data-testid="join-password-error">{error}</p> : null}
      <button type="submit" className="primary" data-testid="join-password-submit" disabled={busy}>{tr(busy ? "password.join.busy" : "password.join.submit")}</button>
    </form>
  );
}

/** D109: on the signed-out screen, members who joined with a password sign in here. Folded away so the owner's screen stays as it was. */
/** `member`: D149 PR 2, under the Automapal button the form is for members only, behind "Member with an Orcie password?". */
export function PasswordSignIn({ api, onSignedIn, member = false }: { api: Pick<Api, "signInWithPassword">; onSignedIn: () => void; member?: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [field, setField] = useState<Field>("both");
  const errId = useId();
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const tr = useT();
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    // #186: an empty field takes focus; after a refusal the (cleared) password does.
    if (!email.trim()) { setError(PASSWORD_TEXT["bad_request"]!); setField("email"); emailRef.current?.focus(); return; }
    if (!password) { setError(PASSWORD_TEXT["bad_request"]!); setField("password"); passwordRef.current?.focus(); return; }
    setBusy(true); setError("");
    api.signInWithPassword(email.trim(), password).then(() => { setPassword(""); onSignedIn(); },
      (err: unknown) => { setPassword(""); setError(passwordErrorText(err, "signin")); setField("both"); focusField(passwordRef.current); }).finally(() => setBusy(false));
  };
  return (
    <details className="so-card password-signin" data-testid="password-signin">
      <summary>{tr(member ? "password.signin.member" : "password.signin.summary")}</summary>
      <form className="password-form" onSubmit={submit} noValidate>
        <label>{tr("password.field.email")}
          <input ref={emailRef} type="email" data-testid="password-signin-email" {...invalidProps(error, field, "email", errId)} autoComplete="username" inputMode="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>{tr("password.field.password")}
          <input ref={passwordRef} type="password" data-testid="password-signin-password" {...invalidProps(error, field, "password", errId)} autoComplete="current-password" maxLength={1024} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error ? <p className="error" role="alert" id={errId} data-testid="password-signin-error">{error}</p> : null}
        <button type="submit" className="primary" data-testid="password-signin-submit" disabled={busy}>{tr(busy ? "password.signin.busy" : "password.signin.submit")}</button>
        <p className="admin-sub">{tr("password.signin.forgot")}</p>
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
  const tr = useT();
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
      <p className="so-brand"><Logo />Orcie</p>
      {usable === null ? <p className="so-lead" data-testid="reset-loading">{tr("password.reset.loading")}</p>
        : done ? <>
          <h1>{tr("password.reset.done.title")}</h1>
          <p className="so-lead" data-testid="reset-done">{tr("password.reset.done.lead")}</p>
          <p><a className="primary-link" data-testid="reset-signin" href="/">{tr("password.reset.signin")}</a></p>
        </> : !usable ? <>
          <h1>{tr("password.reset.unknown.title")}</h1>
          <p className="so-lead" data-testid="reset-unknown">{tr("password.reset.unknown.lead")}</p>
        </> : <>
          <h1>{tr("password.reset.title")}</h1>
          <form className="so-card password-form" data-testid="reset-form" onSubmit={submit} noValidate>
            <label>{tr("password.reset.field")}
              <input type="password" data-testid="reset-password" autoComplete="new-password" maxLength={PASSWORD_MAX * 2} value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <p className="admin-sub">{tr("password.reset.hint", { min: PASSWORD_MIN })}</p>
            {error ? <p className="error" role="alert" data-testid="reset-error">{error}</p> : null}
            <button type="submit" className="primary" data-testid="reset-submit" disabled={busy}>{tr(busy ? "password.reset.busy" : "password.reset.submit")}</button>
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
  const tr = useT();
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
      <label>{tr("password.change.current")}
        <input type="password" data-testid="change-password-current" autoComplete="current-password" maxLength={1024} value={current} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      <label>{tr("password.change.next")}
        <input type="password" data-testid="change-password-next" autoComplete="new-password" maxLength={PASSWORD_MAX * 2} value={next} onChange={(e) => setNext(e.target.value)} />
      </label>
      {error ? <p className="error" role="alert" data-testid="change-password-error">{error}</p> : null}
      {done ? <p role="status" data-testid="change-password-done">{tr("password.change.done")}</p> : null}
      <button type="submit" className="primary" data-testid="change-password-submit" disabled={busy}>{tr(busy ? "password.change.busy" : "password.change.submit")}</button>
    </form>
  );
}
