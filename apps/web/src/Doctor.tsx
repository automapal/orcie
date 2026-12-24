// Item 4 (commander, Phase 1 onboarding): the `orcie doctor` checks in the web, in Settings and on Home while something is wrong,
// each with its fix. The server runs the same checks as the CLI (GET /api/doctor, owner only); this only shows them.
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { focusIfLost, useFocusAfter } from "./focusAfter";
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
  const [error, setError] = useState(false);
  // #298 [automapal-orcie-fe-3]: resolves to the new checks (null when the run failed), so a caller can tell whether its banner stays.
  const run = useCallback(async (): Promise<DoctorCheck[] | undefined | null> => {
    setBusy(true); setError(false);
    try { const next = typeof api.doctor === "function" ? await api.doctor() : undefined; setChecks(next); return next; }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else { setError(true); setChecks((c) => c ?? []); } return null; }
    finally { setBusy(false); }
  }, [api, onSignedOut]);
  useEffect(() => { void run(); }, [run]);
  return { checks, busy, error, run };
}

function CheckRow({ c, onAction, busy }: { c: DoctorCheck; onAction: (c: DoctorCheck) => void; busy: boolean }) {
  const tr = useT();
  const label = actionLabel(c);
  const w = doctorWords(c);
  return (
    <li className={`doctor-check ${c.level}`} data-testid="doctor-check" data-level={c.level} data-id={c.id} data-name={c.name}>
      <span className="doctor-mark" role="img" aria-label={c.level === "ok" ? tr("doctor.level.ok") : c.level === "warn" ? tr("doctor.level.warn") : tr("doctor.level.fail")}>{c.level === "ok" ? "✓" : c.level === "warn" ? "!" : "✕"}</span>
      <span className="doctor-body">
        <b>{w.name}</b>
        <small data-testid="doctor-detail">{withCode(w.detail)}</small>
        {c.level !== "ok" && w.fix ? <small className="doctor-fix" data-testid="doctor-fix">{tr("doctor.fix")}{withCode(w.fix)}</small> : null}
      </span>
      {c.level !== "ok" && label ? <button type="button" className="gs-action" data-testid="doctor-action" data-action={c.action} disabled={busy} onClick={() => onAction(c)}>{label}</button> : null}
    </li>
  );
}

// #298 [automapal-orcie-fe-3]: Run again and the restart button are disabled while they work, which drops keyboard focus on
// <body>. Run again gets focus back when it is done; a restart moves focus to the note that says how it went (the check
// re-runs after it, and its row may go).
function useActions(api: DoctorApi, run: () => Promise<DoctorCheck[] | undefined | null>, onOpenProviders: (() => void) | undefined, onSignedOut: () => void, root: RefObject<HTMLDivElement | null>) {
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [acting, setActing] = useState(false);
  const focusAfter = useFocusAfter(root);
  const act = useCallback((c: DoctorCheck) => {
    setNote(undefined);
    if (c.action === "providers") { onOpenProviders?.(); return; }
    if (c.action !== "restart-agents" || !c.agentIds?.length) return;
    setActing(true);
    focusAfter({ testid: "doctor-note" });
    Promise.all(c.agentIds.map((id) => api.restartAgent(id)))
      .then(() => { setNote({ ok: true, text: DOCTOR_TEXT.restarted }); })
      .catch((e: unknown) => { if (e instanceof SignedOutError) onSignedOut(); else setNote({ ok: false, text: DOCTOR_TEXT.restartFailed }); })
      .finally(() => { setActing(false); void run(); });
  }, [api, run, onOpenProviders, onSignedOut, focusAfter]);
  const runAgain = useCallback((testid: string, fallback?: readonly string[]) => {
    focusAfter({ testid });
    // Only once all is well does the Home banner (and so this button) go; while a problem stays, focusAfter puts focus back here.
    void run().then((next) => { if (fallback && next != null && !next.some((c) => c.level !== "ok")) focusIfLost(fallback); });
  }, [run, focusAfter]);
  return { note, acting, act, runAgain };
}

/** Settings: every check, problems first, with Run again. Hidden while the server doesn't serve /api/doctor. */
export function DoctorSection({ api, onSignedOut, onOpenProviders }: { api: DoctorApi; onSignedOut: () => void; onOpenProviders?: (() => void) | undefined }) {
  const tr = useT();
  const { checks, busy, error, run } = useDoctor(api, onSignedOut);
  const root = useRef<HTMLDivElement>(null);
  const { note, acting, act, runAgain } = useActions(api, run, onOpenProviders, onSignedOut, root);
  if (checks === undefined) return null;
  const problems = (checks ?? []).filter((c) => c.level !== "ok").sort((a, b) => (a.level === b.level ? 0 : a.level === "fail" ? -1 : 1));
  const ok = (checks ?? []).filter((c) => c.level === "ok");
  return (
    <div className="doctor" data-testid="doctor-section" id="doctor-section" ref={root}>
      <h2>{DOCTOR_TEXT.title}</h2>
      <p className="admin-sub">{withCode(DOCTOR_TEXT.lead)}</p>
      {checks === null ? <p data-testid="doctor-loading">{tr("doctor.checking")}</p> : <>
        {error ? <p className="error" role="alert" data-testid="doctor-error">{DOCTOR_TEXT.failed}</p> : null}
        {problems.length > 0 ? <ul className="doctor-list" data-testid="doctor-problems">{problems.map((c) => <CheckRow key={c.id} c={c} onAction={act} busy={acting} />)}</ul> : null}
        {!error && checks.length > 0 && (ok.length > 0 || problems.length === 0) ? <p className={problems.length ? "admin-sub" : "admin-ok"} role="status" data-testid="doctor-summary">{problems.length ? DOCTOR_TEXT.okCount(ok.length) : DOCTOR_TEXT.allOk(ok.length)}</p> : null}
        {ok.length > 0 ? <details className="doctor-passed"><summary>{tr("doctor.showPassed")}</summary>
          <ul className="doctor-list" data-testid="doctor-passed">{ok.map((c) => <CheckRow key={c.id} c={c} onAction={act} busy={acting} />)}</ul></details> : null}
      </>}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} tabIndex={-1} data-testid="doctor-note">{withCode(note.text)}</p> : null}
      <div className="row"><button type="button" data-testid="doctor-run" disabled={busy || acting} onClick={() => runAgain("doctor-run")}>{busy ? tr("doctor.checking") : tr("doctor.runAgain")}</button></div>
    </div>
  );
}

/** #298: where focus goes when the Home banner removes itself (all well after Check again). */
const HOME_FOCUS = ["[data-testid='gs-title']", "[data-testid='gs-phone']"] as const;

/** Home (first run and after): only what's wrong, failures before warnings, with the same fixes. Nothing when all is well. */
export function DoctorHomeBanner({ api, onSignedOut, onOpenProviders }: { api: DoctorApi; onSignedOut: () => void; onOpenProviders?: (() => void) | undefined }) {
  const tr = useT();
  const { checks, busy, run } = useDoctor(api, onSignedOut);
  const root = useRef<HTMLDivElement>(null);
  const { note, acting, act, runAgain } = useActions(api, run, onOpenProviders, onSignedOut, root);
  const problems = (checks ?? []).filter((c) => c.level !== "ok").sort((a, b) => (a.level === b.level ? 0 : a.level === "fail" ? -1 : 1));
  if (problems.length === 0 && !note) return null;
  const failing = problems.some((c) => c.level === "fail");
  return (
    <div className={`notice doctor-home${failing ? " fail" : ""}`} data-testid="doctor-home" role="region" aria-label={tr("doctor.title")} ref={root}>
      {problems.length > 0 ? <>
        <b data-testid="doctor-home-title">{failing ? DOCTOR_TEXT.homeTitle : DOCTOR_TEXT.homeWarn}</b>
        <ul className="doctor-list">{problems.map((c) => <CheckRow key={c.id} c={c} onAction={act} busy={acting} />)}</ul>
      </> : null}
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} tabIndex={-1} data-testid="doctor-note">{withCode(note.text)}</p> : null}
      {/* All well after Check again: the banner goes, and focus with it, so it moves to the checklist's title. */}
      <div className="row"><button type="button" data-testid="doctor-home-run" disabled={busy || acting} onClick={() => runAgain("doctor-home-run", HOME_FOCUS)}>{busy ? tr("doctor.checking") : tr("doctor.checkAgain")}</button></div>
    </div>
  );
}
