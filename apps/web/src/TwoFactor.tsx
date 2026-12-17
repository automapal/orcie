import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { copyText } from "./copyText";
import { ApiError, cleanRecoveryCode, SignedOutError, type Api } from "./api";
import { QrCode } from "./QrCode";

// Owner two-factor screens (spec 04 section 2): the code screen, enrolment with a QR code and recovery codes shown once.
// Every message is written here; the server's text is never shown.

export function twoFactorErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "setup_code_required") return "That setup code didn't work. It works once and only for 10 minutes. On the computer running Orcie, run orcie 2fa setup-code for a new one.";
    if (e.code === "2fa_setup_required") return "Set up two-step sign-in first. On the computer running Orcie, run orcie 2fa setup-code and enter the code here.";
    if (e.status === 429 || e.code === "too_many_attempts") return "Too many attempts. Try again later.";
    if (e.code === "bad_code" || e.status === 400) return "That code didn't work. Check the code and your phone's clock, then try again.";
    if (e.code === "2fa_key_unavailable" || e.status === 503) return "This server can't check two-factor codes right now: its key is missing or has changed. On the computer running Orcie, run orcie 2fa-reset, then sign in again.";
    if (e.code === "not_enrolled") return "Two-factor isn't set up yet.";
    if (e.code === "already_enrolled") return "Two-factor is already set up.";
  }
  if (e instanceof Error && /invalid (recovery )?code/.test(e.message)) return "Enter the 6-digit code from your authenticator app.";
  return "Something went wrong. Try again.";
}

/** The server's own wait, in whole minutes (at least 1); 10 when it sent none. */
export function tooManySetupCodes(retryAfter?: number): string {
  const m = retryAfter !== undefined ? Math.max(1, Math.ceil(retryAfter / 60)) : 10;
  return `Too many wrong setup codes. Try again in ${m} minute${m === 1 ? "" : "s"}, or get a new code on the computer running Orcie.`;
}

const digitsOnly = (s: string) => s.replace(/[^0-9]/g, "").slice(0, 6);

function CodeInput({ value, onChange, testId = "twofa-code", autoFocus = true }: { value: string; onChange: (v: string) => void; testId?: string; autoFocus?: boolean }) {
  return (
    <input data-testid={testId} className="code-input" value={value} onChange={(e) => onChange(digitsOnly(e.target.value))}
      inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="123456" aria-label="6-digit code" autoFocus={autoFocus} />
  );
}

/** Shown while the session must pass 2FA and the owner has enrolled. */
export function VerifyScreen({ api, onPassed, onSignedOut }: { api: Api; onPassed: () => void; onSignedOut: () => void }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const ready = useRecovery ? cleanRecoveryCode(recovery).length >= 4 : code.length === 6;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.twoFactorVerify(useRecovery ? { recoveryCode: recovery } : { code });
      onPassed();
    } catch (err) {
      if (err instanceof SignedOutError) { onSignedOut(); return; }
      setError(twoFactorErrorText(err));
      setCode("");
    } finally { setBusy(false); }
  }
  return (
    <main className="twofa" data-testid="twofa-verify">
      <form onSubmit={(e) => void submit(e)} className="twofa-card">
        <h1>Two-factor check</h1>
        {useRecovery ? (
          <>
            <p>Enter one of your recovery codes. Each code works once.</p>
            <input data-testid="twofa-recovery" value={recovery} onChange={(e) => setRecovery(e.target.value)} autoComplete="off" spellCheck={false} aria-label="Recovery code" autoFocus />
          </>
        ) : (
          <>
            <p>Enter the 6-digit code from your authenticator app.</p>
            <CodeInput value={code} onChange={setCode} />
          </>
        )}
        {error ? <p className="error" role="alert" data-testid="twofa-error">{error}</p> : null}
        <button type="submit" data-testid="twofa-submit" disabled={!ready || busy}>{busy ? "Checking…" : "Continue"}</button>
        <button type="button" className="link" data-testid="twofa-switch" onClick={() => { setUseRecovery((v) => !v); setError(undefined); }}>
          {useRecovery ? "Use a code from my app" : "Use a recovery code"}
        </button>
        <p className="hint">Lost your phone and your recovery codes? On the computer running Orcie, run <code>orcie 2fa-reset</code>.</p>
      </form>
    </main>
  );
}

/** Enrolment: start, scan the QR code (or type the secret), confirm with a first code, then save the recovery codes. */
export function EnrollScreen({ api, required, onDone, onCancel, onSignedOut, onCodes, embedded = false }: {
  api: Api; required: boolean; onDone: () => void; onCancel?: () => void; onSignedOut: () => void;
  /** Told when the recovery codes come on screen, so the app keeps this screen mounted until Continue. */
  onCodes?: (() => void) | undefined;
  /** A page inside the app (the owner chose it from the sidebar): Back in the header, no full-screen frame. */
  embedded?: boolean;
  /** A member who was approved must set this up by this time (ISO), or the approval lapses (D78). */
}) {
  const [step, setStep] = useState<"start" | "scan" | "codes">("start");
  const [secret, setSecret] = useState<{ secret: string; otpauthUri: string } | undefined>(undefined);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<readonly string[]>([]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [setupCode, setSetupCode] = useState("");
  const needsSetupCode = api.publicAddress; // D85: on the public address first-time setup needs a code from the computer itself
  // QA: the recovery codes are shown once. While they are on screen and the box isn't ticked, closing or reloading the tab asks
  // first (the browser's own prompt; its text can't be set).
  const unsaved = step === "codes" && !saved;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  async function run<T>(f: () => Promise<T>, text: (e: unknown) => string = twoFactorErrorText): Promise<T | undefined> {
    setBusy(true);
    setError(undefined);
    try { return await f(); }
    catch (err) { if (err instanceof SignedOutError) { onSignedOut(); return undefined; } setError(text(err)); return undefined; }
    finally { setBusy(false); }
  }
  async function start() {
    if (needsSetupCode && setupCode.trim().length === 0) return;
    const s = await run(() => api.twoFactorEnroll(setupCode), (err) =>
      err instanceof ApiError && err.status === 429 ? tooManySetupCodes(err.retryAfter) : twoFactorErrorText(err));
    setSetupCode("");
    if (s) { setSecret({ secret: s.secret, otpauthUri: s.otpauthUri }); setStep("scan"); }
  }
  async function confirm(e?: FormEvent) {
    e?.preventDefault();
    if (code.length !== 6 || busy) return;
    // On the public address the server also answers setup_code_required when another session started setup. The code was used up there,
    // so go back to Start (the setup-code field shows again) and say what to do.
    let another = false;
    const body = await run(() => api.twoFactorConfirm(code), (err) => {
      if (err instanceof ApiError && err.code === "setup_code_required") { another = true; return "Setup was started in another tab or window. Finish it there, or run orcie 2fa setup-code for a new code and start again here."; }
      return twoFactorErrorText(err);
    });
    if (another) { setSecret(undefined); setStep("start"); }
    if (body) { setCodes(body.recoveryCodes.filter((c) => typeof c === "string")); setSecret(undefined); setStep("codes"); onCodes?.(); }
    else setCode("");
  }
  const codesText = codes.join("\n");
  async function copy() {
    try { await copyText(codesText); setCopied(true); } catch { /* clipboard may be unavailable */ }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([`Orcie recovery codes. Each works once.\n\n${codesText}\n`], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url; a.download = "orcie-recovery-codes.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <Frame embedded={embedded} cover={embedded && step === "codes"}>
      <div className="twofa-card">
        <h1>{embedded && onCancel && step !== "codes" ? <button type="button" className="back" data-testid="back" onClick={onCancel} aria-label="Back">‹</button> : null}Set up two-factor</h1>
        <ol className="twofa-steps" aria-label="Steps" data-testid="twofa-steps">
          {(["Get an authenticator app", "Scan the code", "Save recovery codes"] as const).map((t, i) => {
            const at = step === "start" ? 0 : step === "scan" ? 1 : 2;
            return <li key={t} className={i === at ? "now" : i < at ? "done" : undefined} aria-current={i === at ? "step" : undefined}>{t}</li>;
          })}
        </ol>
        {step === "start" ? (
          <>
            <p>{required ? "This Orcie needs a second step at sign-in. " : ""}With two-factor, signing in also needs a 6-digit code from your phone. Someone who gets hold of a sign-in link still can't get in without it.</p>
            <p>You need an authenticator app on your phone, such as Google Authenticator, 1Password or Authy. It takes about a minute.</p>
            {needsSetupCode ? (
              <>
                <p>You're on the public address, so first get a setup code. On the computer running Orcie, run <code>orcie 2fa setup-code</code>, then enter it here. It works once and for 10 minutes.</p>
                <input data-testid="twofa-setup-code" value={setupCode} onChange={(e) => setSetupCode(e.target.value.replace(/\s+/g, "").slice(0, 20))} autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-label="Setup code" />
              </>
            ) : null}
            {error ? <p className="error" role="alert" data-testid="twofa-error">{error}</p> : null}
            <button type="button" data-testid="twofa-start" disabled={busy || (needsSetupCode && setupCode.length === 0)} onClick={() => void start()}>{busy ? "Starting…" : "Start"}</button>
            {onCancel && !required ? <button type="button" className="link" data-testid="twofa-cancel" onClick={onCancel}>{embedded ? "Cancel" : "Not now"}</button> : null}
          </>
        ) : null}
        {step === "scan" && secret ? (
          <form onSubmit={(e) => void confirm(e)}>
            <p>In your authenticator app, add an account and scan this code.</p>
            <QrCode text={secret.otpauthUri} label="QR code for your authenticator app" />
            <details className="secret">
              <summary>Can't scan it? Type this key instead</summary>
              <code data-testid="twofa-secret" className="secret-text">{secret.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
            </details>
            <p>Then enter the 6-digit code it shows.</p>
            <CodeInput value={code} onChange={setCode} autoFocus={false} />
            {error ? <p className="error" role="alert" data-testid="twofa-error">{error}</p> : null}
            <button type="submit" data-testid="twofa-confirm" disabled={code.length !== 6 || busy}>{busy ? "Checking…" : "Turn on two-factor"}</button>
          </form>
        ) : null}
        {step === "codes" ? (
          <>
            <p><strong>Save your recovery codes.</strong> If you lose your phone, each code lets you in once. They won't be shown again.</p>
            <ol className="recovery-codes" data-testid="recovery-codes">{codes.map((c, i) => <li key={i}><code>{c}</code></li>)}</ol>
            <div className="row">
              <button type="button" data-testid="recovery-copy" onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</button>
              <button type="button" data-testid="recovery-download" onClick={download}>Download</button>
            </div>
            <label className="check"><input type="checkbox" data-testid="recovery-saved" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I saved these codes somewhere safe</label>
            <button type="button" data-testid="twofa-done" disabled={!saved} onClick={onDone}>Continue</button>
            {!saved ? <p className="hint" data-testid="twofa-done-why">Tick the box once the codes are saved, to continue.</p> : null}
          </>
        ) : null}
      </div>
    </Frame>
  );
}

/** Full screen when Orcie requires two-factor before anything else; a page in the app when the owner chose it. */
function Frame({ embedded, cover, children }: { embedded: boolean; cover: boolean; children: ReactNode }) {
  // The recovery codes are shown once: from that step on, an in-app page covers the whole window (sidebar included), so a
  // stray click can't take the owner away before they are saved.
  return embedded
    ? <section className={cover ? "twofa embedded cover" : "twofa embedded"} data-testid="twofa-enroll" aria-label="Set up two-factor"
        {...(cover ? { role: "dialog", "aria-modal": true } : {})}>{children}</section>
    : <main className="twofa" data-testid="twofa-enroll">{children}</main>;
}
