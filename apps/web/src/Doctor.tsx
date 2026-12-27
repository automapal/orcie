// Item 4 (commander, Phase 1 onboarding): the `orcie doctor` checks in the web, in Settings and on Home while something is wrong,
// each with its fix. The server runs the same checks as the CLI (GET /api/doctor, owner only); this only shows them.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { SignedOutError, type Api, type DoctorCheck } from "./api";
import { t, useT } from "./i18n";
import { doctorWords } from "./doctorText";

// D140: read in the current language each time (getters, as PASSWORD_TEXT). D140d: each check's name, detail and fix come
// from doctorWords (the server's code and params in the person's language; the server's English when it has no code).
export const DOCTOR_TEXT = {
  get title() { return t("doctor.title"); },
  get lead() { return t("doctor.lead"); },
  allOk: (n: number) => t("doctor.allOk", { count: n }),
  okCount: (n: number) => t("doctor.okCount", { count: n }),
  get failed() { return t("doctor.failed"); },
  get homeTitle() { return t("doctor.homeTitle"); },
  get homeWarn() { return t("doctor.homeWarn"); },
  get restarted() { return t("doctor.restarted"); },
  get restartFailed() { return t("doctor.restartFailed"); },
  get restarting() { return t("doctor.restarting"); },
};

/** Text with `code` spans, as the CLI writes its fixes; React text nodes only. */
export function withCode(text: string): ReactNode[] {
  return text.split("`").map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));
}

export function actionLabel(c: DoctorCheck): string | undefined {
  if (c.action === "providers") return t("doctor.action.providers");
  if (c.action === "restart-agents" && c.agentIds && c.agentIds.length > 0) return c.agentIds.length === 1 ? t("doctor.action.restartOne") : t("doctor.action.restartAll");
  return undefined;
}

type DoctorApi = Pick<Api, "doctor" | "restartAgent">;

function useDoctor(api: DoctorApi, onSignedOut: () => void) {
  const [checks, setChecks] = useState<DoctorCheck[] | undefined | null>(null); // null: loading; undefined: not served
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState(false);
  // #304 [automapal-orcie-fe-2]: Run again stays focusable while it runs (aria-disabled); a second press does nothing.
  // Board #232 [automapal-orcie-fe-4]: it resolves with what this run found (null: it didn't run or failed), so a run the
  // owner asked for can say how it went.
  const run = useCallback(async (): Promise<DoctorCheck[] | null> => {
    if (busyRef.current) return null;
    busyRef.current = true; setBusy(true); setError(false);
    try { const got = typeof api.doctor === "function" ? await api.doctor() : undefined; setChecks(got); return got ?? null; }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setError(true); setChecks((c) => c ?? []); } return null; }
    finally { busyRef.current = false; setBusy(false); }
  }, [api, onSignedOut]);
  useEffect(() => { void run(); }, [run]);
  return { checks, busy, error, run };
}

function CheckRow({ c, onAction, busy }: { c: DoctorCheck; onAction: (c: DoctorCheck) => void; busy: boolean }) {
  const tr = useT();
  const label = actionLabel(c);
  const w = doctorWords(c);
  // #428 [automapal-orcie-fe-4]: the fix button is described by the check it fixes (two rows can offer "Restart the agent").
  const nameId = useId();
  return (
    <li className={`doctor-check ${c.level}`} data-testid="doctor-check" data-level={c.level} data-id={c.id} data-name={c.name}>
      <span className="doctor-mark" role="img" aria-label={c.level === "ok" ? tr("doctor.level.ok") : c.level === "warn" ? tr("doctor.level.warn") : tr("doctor.level.fail")}>{c.level === "ok" ? "✓" : c.level === "warn" ? "!" : "✕"}</span>
      <span className="doctor-body">
        <b id={nameId}>{w.name}</b>
        <small data-testid="doctor-detail">{withCode(w.detail)}</small>
        {c.level !== "ok" && w.fix ? <small className="doctor-fix" data-testid="doctor-fix">{tr("doctor.fix")}{withCode(w.fix)}</small> : null}
      </span>
      {c.level !== "ok" && label ? <button type="button" className="gs-action" data-testid="doctor-action" data-action={c.action} aria-describedby={nameId} aria-disabled={busy} onClick={() => { if (!busy) onAction(c); }}>{label}</button> : null}
    </li>
  );
}

function useActions(api: DoctorApi, run: () => Promise<unknown>, onOpenProviders: (() => void) | undefined, onSignedOut: () => void) {
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [acting, setActing] = useState(false);
  const actingRef = useRef(false);
  // #304 [automapal-orcie-fe-2]: after a restart focus goes to the note that says how it went (the button may stay or go
  // on the new run, so this moves focus off it rather than waiting for it to drop).
  const noteFocus = useRef(false);
  useEffect(() => {
    if (!note || !noteFocus.current) return;
    noteFocus.current = false;
    document.querySelector<HTMLElement>("[data-testid=doctor-note]")?.focus();
  }, [note]);
  const act = useCallback((c: DoctorCheck) => {
    if (actingRef.current) return;
    setNote(undefined);
    if (c.action === "providers") { onOpenProviders?.(); return; }
    if (c.action !== "restart-agents" || !c.agentIds?.length) return;
    actingRef.current = true; setActing(true);
    Promise.all(c.agentIds.map((id) => api.restartAgent(id)))
      .then(() => { noteFocus.current = true; setNote({ ok: true, text: DOCTOR_TEXT.restarted }); })
      .catch((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else { noteFocus.current = true; setNote({ ok: false, text: DOCTOR_TEXT.restartFailed }); } })
      .finally(() => { actingRef.current = false; setActing(false); void run(); });
  }, [api, run, onOpenProviders, onSignedOut]);
  return { note, acting, act };
}

const problemsOf = (checks: readonly DoctorCheck[]) => checks.filter((c) => c.level !== "ok").sort((a, b) => (a.level === b.level ? 0 : a.level === "fail" ? -1 : 1));

/** Board #232 [automapal-orcie-fe-4]: what a run the owner asked for found, for a screen reader (the list changes in place,
 * and a failed run already says so in its alert). */
function resultWords(checks: readonly DoctorCheck[]): string[] {
  const problems = problemsOf(checks);
  const ok = checks.length - problems.length;
  if (problems.length === 0) return [DOCTOR_TEXT.allOk(ok)];
  return [problems.some((c) => c.level === "fail") ? DOCTOR_TEXT.homeTitle : DOCTOR_TEXT.homeWarn, ...(ok > 0 ? [DOCTOR_TEXT.okCount(ok)] : [])];
}

/** Settings: every check, problems first, with Run again. Hidden while the server doesn't serve /api/doctor. */
export function DoctorSection({ api, onSignedOut, onOpenProviders }: { api: DoctorApi; onSignedOut: () => void; onOpenProviders?: (() => void) | undefined }) {
  const tr = useT();
  const { checks, busy, error, run } = useDoctor(api, onSignedOut);
  const { note, acting, act } = useActions(api, run, onOpenProviders, onSignedOut);
  const [said, setSaid] = useState<string[]>([]);
  const again = () => { if (acting || busy) return; setSaid([]); void run().then((got) => { if (got) setSaid(resultWords(got)); }); };
  const errId = useId();
  if (checks === undefined) return null;
  const problems = problemsOf(checks ?? []);
  const ok = (checks ?? []).filter((c) => c.level === "ok");
  return (
    <div className="doctor" data-testid="doctor-section" id="doctor-section">
      <h2>{DOCTOR_TEXT.title}</h2>
      <p className="admin-sub">{withCode(DOCTOR_TEXT.lead)}</p>
      {checks === null ? <p role="status" data-testid="doctor-loading">{tr("doctor.checking")}</p> : <>
        {error ? <p className="error" role="alert" id={errId} data-testid="doctor-error">{DOCTOR_TEXT.failed}</p> : null}
        {problems.length > 0 ? <ul className="doctor-list" data-testid="doctor-problems">{problems.map((c) => <CheckRow key={c.id} c={c} onAction={act} busy={acting} />)}</ul> : null}
        {!error && checks.length > 0 && (ok.length > 0 || problems.length === 0) ? <p className={problems.length ? "admin-sub" : "admin-ok"} data-testid="doctor-summary">{problems.length ? DOCTOR_TEXT.okCount(ok.length) : DOCTOR_TEXT.allOk(ok.length)}</p> : null}
        {ok.length > 0 ? <details className="doctor-passed"><summary>{tr("doctor.showPassed")}</summary>
          <ul className="doctor-list" data-testid="doctor-passed">{ok.map((c) => <CheckRow key={c.id} c={c} onAction={act} busy={acting} />)}</ul></details> : null}
      </>}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} tabIndex={-1} data-testid="doctor-note">{withCode(note.text)}</p> : null}
      {/* #428 [automapal-orcie-fe-4]: a restart that runs is said here too (its button does not change). */}
      <p className="sr-only" role="status" data-testid="doctor-announce">{acting ? DOCTOR_TEXT.restarting : said.map((w, i) => <span key={i}>{w} </span>)}</p>
      <div className="row"><button type="button" data-testid="doctor-run" aria-disabled={busy || acting} aria-describedby={error && checks !== null ? errId : undefined} onClick={again}>{busy ? tr("doctor.checking") : tr("doctor.runAgain")}</button></div>
    </div>
  );
}

/** Home (first run and after): only what's wrong, failures before warnings, with the same fixes. Nothing when all is well. */
export function DoctorHomeBanner({ api, onSignedOut, onOpenProviders }: { api: DoctorApi; onSignedOut: () => void; onOpenProviders?: (() => void) | undefined }) {
  const tr = useT();
  const { checks, busy, error, run } = useDoctor(api, onSignedOut);
  const { note, acting, act } = useActions(api, run, onOpenProviders, onSignedOut);
  const errId = useId();
  // Board #232 [automapal-orcie-fe-4]: Check again that finds nothing wrong takes the banner, and the focused button, away.
  // Focus goes to the page's title (the banner sits in Get started, under it) and a status that stays says all passed.
  const box = useRef<HTMLDivElement>(null);
  const [cleared, setCleared] = useState("");
  const again = () => {
    if (acting || busy) return;
    const host = box.current?.parentElement;
    setCleared("");
    void run().then((got) => {
      if (!got || problemsOf(got).length > 0) return;
      setCleared(DOCTOR_TEXT.allOk(got.length));
      if (host?.contains(document.activeElement) || document.activeElement === document.body) host?.querySelector<HTMLElement>("h1[tabindex]")?.focus();
    });
  };
  const problems = problemsOf(checks ?? []);
  const failing = problems.some((c) => c.level === "fail");
  const status = <p className="sr-only" role="status" data-testid="doctor-home-cleared">{acting ? DOCTOR_TEXT.restarting : cleared}</p>;
  const shown = problems.length > 0 || !!note;
  return (<>
    {status}
    {shown ? <div className={`notice doctor-home${failing ? " fail" : ""}`} data-testid="doctor-home" role="region" aria-label={tr("doctor.title")} ref={box}>
      {problems.length > 0 ? <>
        <b data-testid="doctor-home-title">{failing ? DOCTOR_TEXT.homeTitle : DOCTOR_TEXT.homeWarn}</b>
        <ul className="doctor-list">{problems.map((c) => <CheckRow key={c.id} c={c} onAction={act} busy={acting} />)}</ul>
      </> : null}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} tabIndex={-1} data-testid="doctor-note">{withCode(note.text)}</p> : null}
      {/* #428 [automapal-orcie-fe-4]: a Check again that didn't run says so (it was silent here), tied to the button. */}
      {error ? <p className="error" role="alert" id={errId} data-testid="doctor-home-error">{DOCTOR_TEXT.failed}</p> : null}
      <div className="row"><button type="button" data-testid="doctor-home-run" aria-disabled={busy || acting} aria-describedby={error ? errId : undefined} onClick={again}>{busy ? tr("doctor.checking") : tr("doctor.checkAgain")}</button></div>
    </div> : null}
  </>);
}
