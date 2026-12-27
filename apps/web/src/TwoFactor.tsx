import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useFocusOnOpen } from "./focusOnOpen";
import { useFocusAfter } from "./focusAfter";
import { copyText } from "./copyText";
import { ApiError, cleanRecoveryCode, SignedOutError, type Api } from "./api";
import { QrCode } from "./QrCode";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";
import { bothNodes } from "./commands";
import { trapTab } from "./modalFocus";

// Owner two-factor screens (spec 04 section 2): the code screen, enrolment with a QR code and recovery codes shown once.
// Every message is written here; the server's text is never shown. Words in en.json / zh-CN.json under twofa.* (D140, #189).

export function twoFactorErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "setup_code_required") return t("twofa.err.setupCode");
    if (e.code === "2fa_setup_required") return t("twofa.err.setupRequired");
    if (e.status === 429 || e.code === "too_many_attempts") return t("twofa.err.tooMany");
    if (e.code === "bad_code" || e.status === 400) return t("twofa.err.badCode");
    if (e.code === "2fa_key_unavailable" || e.status === 503) return t("twofa.err.keyUnavailable");
    if (e.code === "not_enrolled") return t("twofa.err.notEnrolled");
    if (e.code === "already_enrolled") return t("twofa.err.alreadyEnrolled");
  }
  if (e instanceof Error && /invalid (recovery )?code/.test(e.message)) return t("twofa.code.lead");
  return t("twofa.err.generic");
}

/** The server's own wait, in whole minutes (at least 1); 10 when it sent none. */
export function tooManySetupCodes(retryAfter?: number): string {
  const m = retryAfter !== undefined ? Math.max(1, Math.ceil(retryAfter / 60)) : 10;
  return t("twofa.err.tooManySetupCodes", { count: m });
}

const digitsOnly = (s: string) => s.replace(/[^0-9]/g, "").slice(0, 6);

// [automapal-orcie-fe-3] `errorId` names the error line on screen, if any: the field is then marked invalid and the error is
// read as its description, so a screen reader that comes back to the field hears why (the alert is read only once).
const invalid = (errorId: string | undefined) => errorId ? { "aria-invalid": true, "aria-describedby": errorId } as const : {};

function CodeInput({ value, onChange, testId = "twofa-code", autoFocus = true, errorId }: { value: string; onChange: (v: string) => void; testId?: string; autoFocus?: boolean; errorId?: string | undefined }) {
  const tr = useT();
  return (
    <input data-testid={testId} className="code-input" value={value} onChange={(e) => onChange(digitsOnly(e.target.value))}
      inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="123456" aria-label={tr("twofa.code.label")} autoFocus={autoFocus} {...invalid(errorId)} />
  );
}

/** Shown while the session must pass 2FA and the owner has enrolled. */
export function VerifyScreen({ api, onPassed, onSignedOut }: { api: Api; onPassed: () => void; onSignedOut: () => void }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const tr = useT();
  const formRef = useRef<HTMLFormElement>(null);
  const errId = useId();
  const errorId = error ? errId : undefined;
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
      // [automapal-orcie-frontend] Continue turns disabled while busy (focus that was on it fell to the page): the code is wrong, so
      // focus its input to type it again.
      formRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    } finally { setBusy(false); }
  }
  return (
    <main className="twofa" data-testid="twofa-verify">
      <form ref={formRef} onSubmit={(e) => void submit(e)} className="twofa-card">
        <h1>{tr("twofa.verify.heading")}</h1>
        {useRecovery ? (
          <>
            <p>{tr("twofa.verify.recoveryLead")}</p>
            <input data-testid="twofa-recovery" value={recovery} onChange={(e) => setRecovery(e.target.value)} autoComplete="off" spellCheck={false} aria-label={tr("twofa.verify.recoveryLabel")} autoFocus {...invalid(errorId)} />
          </>
        ) : (
          <>
            <p>{tr("twofa.code.lead")}</p>
            <CodeInput value={code} onChange={setCode} errorId={errorId} />
          </>
        )}
        {error ? <p className="error" role="alert" id={errId} data-testid="twofa-error">{error}</p> : null}
        <button type="submit" data-testid="twofa-submit" disabled={!ready} aria-disabled={busy || undefined}>{busy ? tr("twofa.checking") : tr("twofa.continue")}</button>
        {/* #457 [automapal-orcie-fe-4]: the button's new text isn't announced; this line says the code is being checked. */}
        <p className="sr-only" role="status" data-testid="twofa-status">{busy ? tr("twofa.checking") : ""}</p>
        <button type="button" className="link" data-testid="twofa-switch" onClick={() => { setUseRecovery((v) => !v); setError(undefined); }}>
          {useRecovery ? tr("twofa.verify.useApp") : tr("twofa.verify.useRecovery")}
        </button>
        <p className="hint">{rich(tr("twofa.verify.lost"), { cmd: bothNodes(tr, "orcie 2fa-reset") })}</p>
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
  const tr = useT();
  const [step, setStep] = useState<"start" | "scan" | "codes">("start");
  const [secret, setSecret] = useState<{ secret: string; otpauthUri: string } | undefined>(undefined);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<readonly string[]>([]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [copied, setCopied] = useState<"yes" | "failed" | undefined>(undefined);
  const focusAfter = useFocusAfter();
  const errId = useId();
  const errorId = error ? errId : undefined;
  // #457 [automapal-orcie-fe-4]: the setup-code field is described by the line saying where the code comes from (after the
  // error, when shown), the recovery list is named by its title, and Continue's reason has an id of its own.
  const setupWhyId = useId(), codesTitleId = useId(), doneWhyId = useId();
  const secretId = useId(); // #337 [automapal-orcie-fe-2]: the secret as text describes the QR code
  const [setupCode, setSetupCode] = useState("");
  const needsSetupCode = api.publicAddress; // D85: on the public address first-time setup needs a code from the computer itself
  // QA: the recovery codes are shown once. While they are on screen and the box isn't ticked, closing or reloading the tab asks
  // first (the browser's own prompt; its text can't be set).
  // #174 [automapal-orcie-frontend]: the title takes focus when the page opens, and each step's lead takes it when Start or
  // Turn on removes the button pressed (focus fell to <body>; on the codes step it was outside the dialog that covers the window).
  const titleRef = useFocusOnOpen();
  const scanRef = useRef<HTMLParagraphElement>(null);
  const codesRef = useRef<HTMLParagraphElement>(null);
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) { firstStep.current = false; return; }
    (step === "scan" ? scanRef : step === "codes" ? codesRef : titleRef).current?.focus();
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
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
    if (busy || (needsSetupCode && setupCode.trim().length === 0)) return;
    const s = await run(() => api.twoFactorEnroll(setupCode), (err) =>
      err instanceof ApiError && err.status === 429 ? tooManySetupCodes(err.retryAfter) : twoFactorErrorText(err));
    setSetupCode("");
    // [automapal-orcie-frontend] Start is disabled while busy (and the setup code is cleared): after an error, focus the field to fix.
    if (!s) focusAfter({ testid: needsSetupCode ? "twofa-setup-code" : "twofa-start" });
    if (s) { setSecret({ secret: s.secret, otpauthUri: s.otpauthUri }); setStep("scan"); }
  }
  async function confirm(e?: FormEvent) {
    e?.preventDefault();
    if (code.length !== 6 || busy) return;
    // On the public address the server also answers setup_code_required when another session started setup. The code was used up there,
    // so go back to Start (the setup-code field shows again) and say what to do.
    let another = false;
    const body = await run(() => api.twoFactorConfirm(code), (err) => {
      if (err instanceof ApiError && err.code === "setup_code_required") { another = true; return t("twofa.err.anotherTab"); }
      return twoFactorErrorText(err);
    });
    if (another) { setSecret(undefined); setStep("start"); }
    if (body) { setCodes(body.recoveryCodes.filter((c) => typeof c === "string")); setSecret(undefined); setStep("codes"); onCodes?.(); }
    else { setCode(""); if (!another) focusAfter({ testid: "twofa-code" }); }
  }
  const codesText = codes.join("\n");
  async function copy() {
    try { await copyText(codesText); setCopied("yes"); } catch { setCopied("failed"); /* clipboard may be unavailable */ }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([`${tr("twofa.codes.fileHeader")}\n\n${codesText}\n`], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url; a.download = "orcie-recovery-codes.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <Frame embedded={embedded} cover={embedded && step === "codes"}>
      <div className="twofa-card">
        {/* #465 [automapal-orcie-fe-4]: Back sits beside the heading, not in it, so the heading's name is only its title. */}
        <div className="twofa-head">
          {embedded && onCancel && step !== "codes" ? <button type="button" className="back" data-testid="back" onClick={onCancel} aria-label={tr("twofa.enroll.back")}>‹</button> : null}
          <h1 ref={titleRef} tabIndex={-1} data-testid="twofa-title">{tr("twofa.enroll.heading")}</h1>
        </div>
        <ol className="twofa-steps" aria-label={tr("twofa.enroll.steps")} data-testid="twofa-steps">
          {([tr("twofa.enroll.step.app"), tr("twofa.enroll.step.scan"), tr("twofa.enroll.step.save")] as const).map((label, i) => {
            const at = step === "start" ? 0 : step === "scan" ? 1 : 2;
            return <li key={i} className={i === at ? "now" : i < at ? "done" : undefined} aria-current={i === at ? "step" : undefined}>{label}</li>;
          })}
        </ol>
        {step === "start" ? (
          <>
            <p>{tr(required ? "twofa.enroll.leadRequired" : "twofa.enroll.lead")}</p>
            <p>{tr("twofa.enroll.app")}</p>
            {needsSetupCode ? (
              <>
                <p id={setupWhyId} data-testid="twofa-setup-why">{rich(tr("twofa.enroll.publicSetup"), { cmd: bothNodes(tr, "orcie 2fa setup-code") })}</p>
                <input data-testid="twofa-setup-code" value={setupCode} onChange={(e) => setSetupCode(e.target.value.replace(/\s+/g, "").slice(0, 20))} autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-label={tr("twofa.enroll.setupCodeLabel")}
                  {...invalid(errorId)} aria-describedby={errorId ? `${errorId} ${setupWhyId}` : setupWhyId} />
              </>
            ) : null}
            {error ? <p className="error" role="alert" id={errId} data-testid="twofa-error">{error}</p> : null}
            {/* #413 [automapal-orcie-fe-4]: busy buttons are aria-disabled, not disabled, so focus stays on them (a disabled
                button drops it to the page); without a setup-code field, Start is where focus comes back and the error describes it. */}
            <button type="button" data-testid="twofa-start" disabled={needsSetupCode && setupCode.length === 0} aria-disabled={busy || undefined}
              aria-describedby={!needsSetupCode ? errorId : undefined} onClick={() => void start()}>{busy ? tr("twofa.enroll.starting") : tr("twofa.enroll.start")}</button>
            {onCancel && !required ? <button type="button" className="link" data-testid="twofa-cancel" onClick={onCancel}>{embedded ? tr("twofa.enroll.cancel") : tr("twofa.enroll.notNow")}</button> : null}
          </>
        ) : null}
        {step === "scan" && secret ? (
          <form onSubmit={(e) => void confirm(e)}>
            <p ref={scanRef} tabIndex={-1} data-testid="twofa-scan-lead">{tr("twofa.enroll.scanLead")}</p>
            <QrCode text={secret.otpauthUri} label={tr("twofa.enroll.qrLabel")} describedBy={secretId} />
            <details className="secret">
              <summary>{tr("twofa.enroll.cantScan")}</summary>
              <code data-testid="twofa-secret" className="secret-text" id={secretId}>{secret.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
            </details>
            <p>{tr("twofa.enroll.scanThen")}</p>
            <CodeInput value={code} onChange={setCode} autoFocus={false} errorId={errorId} />
            {error ? <p className="error" role="alert" id={errId} data-testid="twofa-error">{error}</p> : null}
            <button type="submit" data-testid="twofa-confirm" disabled={code.length !== 6} aria-disabled={busy || undefined}>{busy ? tr("twofa.checking") : tr("twofa.enroll.turnOn")}</button>
          </form>
        ) : null}
        {step === "codes" ? (
          <>
            <p ref={codesRef} tabIndex={-1} data-testid="twofa-codes-lead"><strong id={codesTitleId}>{tr("twofa.codes.title")}</strong> {tr("twofa.codes.lead")}</p>
            <ol className="recovery-codes" data-testid="recovery-codes" aria-labelledby={codesTitleId}>{codes.map((c, i) => <li key={i}><code>{c}</code></li>)}</ol>
            <div className="row">
              <button type="button" data-testid="recovery-copy" onClick={() => void copy()}>{copied === "yes" ? tr("twofa.codes.copied") : tr("twofa.codes.copy")}</button>
              <button type="button" data-testid="recovery-download" onClick={download}>{tr("twofa.codes.download")}</button>
            </div>
            {/* [automapal-orcie-frontend] The button's new text isn't announced; a status line says whether the copy worked. */}
            <p className="hint" role="status" data-testid="recovery-copy-status">{copied === "yes" ? tr("twofa.codes.copiedStatus") : copied === "failed" ? tr("twofa.codes.copyFailed") : ""}</p>
            <label className="check"><input type="checkbox" data-testid="recovery-saved" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> {tr("twofa.codes.saved")}</label>
            <button type="button" data-testid="twofa-done" disabled={!saved} onClick={onDone} aria-describedby={saved ? undefined : doneWhyId}>{tr("twofa.continue")}</button>
            {!saved ? <p className="hint" id={doneWhyId} data-testid="twofa-done-why">{tr("twofa.codes.doneWhy")}</p> : null}
          </>
        ) : null}
        <p className="sr-only" role="status" data-testid="twofa-status">{busy ? tr(step === "start" ? "twofa.enroll.starting" : "twofa.checking") : ""}</p>
      </div>
    </Frame>
  );
}

/** Full screen when Orcie requires two-factor before anything else; a page in the app when the owner chose it. */
function Frame({ embedded, cover, children }: { embedded: boolean; cover: boolean; children: ReactNode }) {
  const tr = useT();
  // The recovery codes are shown once: from that step on, an in-app page covers the whole window (sidebar included), so a
  // stray click can't take the owner away before they are saved.
  return embedded
    ? <section className={cover ? "twofa embedded cover" : "twofa embedded"} data-testid="twofa-enroll" aria-label={tr("twofa.enroll.heading")}
        {...(cover ? { role: "dialog", "aria-modal": true, onKeyDown: trapTab } : {})}>{children}</section>
    : <main className="twofa" data-testid="twofa-enroll">{children}</main>;
}
